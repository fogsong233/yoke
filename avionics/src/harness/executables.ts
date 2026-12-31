import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import { compare, parse } from "semver";
import type { BuiltinDriverId } from "../types";
import { codexAppLocations } from "./windows-appx";

const windows = process.platform === "win32";
const requireFromHost = createRequire(__filename);
export const platform = `${process.platform}-${process.arch}`;
export const claudePlatform =
  process.platform === "linux" &&
  !(process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header
    ?.glibcVersionRuntime
    ? `${platform}-musl`
    : platform;

export const sdkPackages = {
  claude: "@anthropic-ai/claude-agent-sdk",
  cursor: "@cursor/sdk",
  qoder: "@qodercn-ai/qodercn-agent-sdk",
} as const;

export const codexTriples: Readonly<Record<string, string>> = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
};

export function codexEntrypoint(): string | undefined {
  const triple = codexTriples[platform];
  return triple && join("vendor", triple, "bin", exe("codex"));
}

export function exe(name: string): string {
  return windows ? `${name}.exe` : name;
}

export function sdkEntry(name: string, resolve = requireFromHost.resolve): string | undefined {
  try {
    return resolve(name);
  } catch {
    return undefined;
  }
}

export function executableFile(path: string | undefined): path is string {
  if (!path || !isAbsolute(path)) return false;
  // npm shims are handled via the package they point to. Keep unchecked CLI
  // arguments out of a Windows command shell.
  if (windows && [".cmd", ".bat", ".ps1"].includes(extname(path).toLowerCase())) return false;
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function packageFile(
  name: string,
  file: string | undefined,
  resolver = requireFromHost.resolve,
): string | undefined {
  if (!file) return;
  const manifest = sdkEntry(`${name}/package.json`, resolver);
  const candidate = manifest && join(dirname(manifest), file);
  if (executableFile(candidate)) return candidate;
}

export function packagedExecutable(id: BuiltinDriverId): string | undefined {
  switch (id) {
    case "codex":
      return packageFile(`@openai/codex-${platform}`, codexEntrypoint());
    case "claude":
      return packageFile(`${sdkPackages.claude}-${claudePlatform}`, exe("claude"));
    case "qoder": {
      const sdk = sdkEntry(sdkPackages.qoder);
      const candidate = sdk && join(dirname(sdk), "_bundled", exe("qoderclicn"));
      return executableFile(candidate) ? candidate : undefined;
    }
  }
}

const names = {
  codex: ["codex"],
  claude: ["claude"],
  qoder: ["qoderclicn", "qodercli", "qoder"],
  agy: ["agy"],
  cursor: [],
} as const satisfies Record<BuiltinDriverId, readonly string[]>;

function npmExecutable(id: "claude" | "codex", dir: string): string | undefined {
  if (
    !names[id].some((name) =>
      statSync(join(dir, `${name}.cmd`), { throwIfNoEntry: false })?.isFile(),
    )
  )
    return;
  const resolve = createRequire(join(dir, "yoke-resolve.cjs")).resolve;
  switch (id) {
    case "codex": {
      const wrapper = sdkEntry("@openai/codex/package.json", resolve);
      if (wrapper)
        return packageFile(
          `@openai/codex-${platform}`,
          codexEntrypoint(),
          createRequire(wrapper).resolve,
        );
      return packageFile(`@openai/codex-${platform}`, codexEntrypoint(), resolve);
    }
    case "claude":
      return (
        packageFile(`@anthropic-ai/claude-code-${claudePlatform}`, exe("claude"), resolve) ??
        packageFile("@anthropic-ai/claude-code", "cli.js", resolve)
      );
  }
}

function searchDirectories(env: NodeJS.ProcessEnv, home: string) {
  const pathValue = Object.entries(env).find(
    ([key]) => (windows ? key.toUpperCase() : key) === "PATH",
  )?.[1];
  const dirs = [...(pathValue ?? "").split(delimiter), join(home, ".local", "bin")];
  if (windows) {
    const { APPDATA, LOCALAPPDATA } = env;
    if (APPDATA) dirs.push(join(APPDATA, "npm"));
    if (LOCALAPPDATA) {
      dirs.push(join(LOCALAPPDATA, "agy", "bin"), join(LOCALAPPDATA, "Programs", "Claude"));
    }
    dirs.push(join(home, ".local", "codex-desktop-bin"));
  } else {
    dirs.push("/usr/local/bin", "/opt/homebrew/bin", "/usr/bin");
    if (env.npm_config_prefix && isAbsolute(env.npm_config_prefix))
      dirs.push(join(env.npm_config_prefix, "bin"));
  }
  return [...new Set(dirs.filter(isAbsolute))];
}

function executableIn(
  id: BuiltinDriverId,
  dir: string,
  entries?: ReadonlySet<string>,
): string | undefined {
  for (const name of names[id]) {
    const entry = exe(name);
    if (entries && !entries.has(entry)) continue;
    const candidate = join(dir, entry);
    if (executableFile(candidate)) return candidate;
  }
  if (windows && (id === "claude" || id === "codex") && (!entries || entries.has(`${id}.cmd`))) {
    try {
      return npmExecutable(id, dir);
    } catch {
      // A stale or inaccessible PATH directory is not an installed harness.
    }
  }
}

function codexDaemon(env: NodeJS.ProcessEnv, home: string): string | undefined {
  const triple = codexTriples[platform];
  if (!triple) return;
  const suffix = `-${triple}`;
  const homes = new Set([env.CODEX_HOME, join(home, ".codex")]);
  for (const dir of homes) {
    if (!dir || !isAbsolute(dir)) continue;
    const releases = join(dir, "packages", "app-server-daemon", "releases");
    let names: string[];
    try {
      names = readdirSync(releases);
    } catch {
      continue;
    }
    const candidates = names.flatMap((name) => {
      if (!name.endsWith(suffix)) return [];
      const file = join(releases, name, "bin", "codex.exe");
      if (!executableFile(file)) return [];
      try {
        return [
          { file, version: parse(name.slice(0, -suffix.length)), mtime: statSync(file).mtimeMs },
        ];
      } catch {
        return [];
      }
    });
    candidates.sort((a, b) => {
      if (a.version && b.version) return compare(b.version, a.version) || b.mtime - a.mtime;
      return Number(Boolean(b.version)) - Number(Boolean(a.version)) || b.mtime - a.mtime;
    });
    if (candidates.length) return candidates[0].file;
  }
}

function codexDesktop(env: NodeJS.ProcessEnv, home: string): string | undefined {
  const daemon = codexDaemon(env, home);
  if (daemon) return daemon;
  for (const location of codexAppLocations(env)) {
    const file = join(location, "app", "resources", "codex.exe");
    if (executableFile(file)) return file;
  }
}

export function systemExecutable(
  id: BuiltinDriverId,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string | undefined {
  for (const dir of searchDirectories(env, home)) {
    const candidate = executableIn(id, dir);
    if (candidate) return candidate;
  }
  if (windows && id === "codex") return codexDesktop(env, home);
}

export async function systemExecutables(
  ids: readonly BuiltinDriverId[],
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): Promise<ReadonlyMap<BuiltinDriverId, string>> {
  const found = new Map<BuiltinDriverId, string>();
  if (!ids.length) return found;
  const dirs = searchDirectories(env, home);
  // Share one directory read across providers and keep slow PATH mounts off the event loop.
  const listing = await Promise.all(
    dirs.map(async (dir) => {
      try {
        const entries = await readdir(dir);
        return new Set(windows ? entries.map((entry) => entry.toLowerCase()) : entries);
      } catch (error) {
        // Search permission can allow a named executable in an unlistable directory.
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EACCES" || code === "EPERM") return undefined;
        return new Set<string>();
      }
    }),
  );
  const remaining = new Set(ids);
  for (const [index, dir] of dirs.entries()) {
    for (const id of remaining) {
      const candidate = executableIn(id, dir, listing[index]);
      if (candidate) {
        found.set(id, candidate);
        remaining.delete(id);
      }
    }
    if (!remaining.size) break;
  }
  if (windows && remaining.has("codex")) {
    const desktop = codexDesktop(env, home);
    if (desktop) found.set("codex", desktop);
  }
  return found;
}

export function environmentExecutable(id: BuiltinDriverId, env = process.env): string | undefined {
  switch (id) {
    case "codex":
      return env.YOKE_CODEX_BIN ?? env.AGENT_TEAM_CODEX_BIN;
    case "claude":
      return (env.YOKE_CLAUDE_EXECUTABLE ?? env.AGENT_TEAM_CLAUDE_EXECUTABLE)?.trim();
    case "qoder":
      return env.QODERCLI_PATH;
  }
}
