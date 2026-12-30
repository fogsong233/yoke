import { accessSync, constants, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import type { BuiltinDriverId } from "../types";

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

function npmExecutable(id: BuiltinDriverId, dir: string): string | undefined {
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

export function systemExecutable(
  id: BuiltinDriverId,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string | undefined {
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
  for (const dir of new Set(dirs.filter(isAbsolute))) {
    for (const name of names[id]) {
      const candidate = join(dir, exe(name));
      if (executableFile(candidate)) return candidate;
    }
    if (windows) {
      try {
        const candidate = npmExecutable(id, dir);
        if (candidate) return candidate;
      } catch {
        // A stale or inaccessible PATH directory is not an installed harness.
      }
    }
  }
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
