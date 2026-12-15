import * as fs from "fs";
import * as os from "os";
import * as path from "path";
// On PATH, else where agy's installer puts it (a service's PATH often lacks
// ~/.local/bin).
export function agyBinary(): string {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  dirs.push(path.join(os.homedir(), ".local", "bin"));
  for (const dir of dirs) {
    const bin = path.join(dir, process.platform === "win32" ? "agy.exe" : "agy");
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch {
      // not here
    }
  }
  throw new Error("agy (Antigravity CLI) not found on PATH or in ~/.local/bin");
}

const PLATFORM_PACKAGES: Record<string, [string, string]> = {
  "linux-x64": ["@openai/codex-linux-x64", "x86_64-unknown-linux-musl"],
  "linux-arm64": ["@openai/codex-linux-arm64", "aarch64-unknown-linux-musl"],
  "darwin-x64": ["@openai/codex-darwin-x64", "x86_64-apple-darwin"],
  "darwin-arm64": ["@openai/codex-darwin-arm64", "aarch64-apple-darwin"],
  "win32-x64": ["@openai/codex-win32-x64", "x86_64-pc-windows-msvc"],
  "win32-arm64": ["@openai/codex-win32-arm64", "aarch64-pc-windows-msvc"],
};

// The native binary the @openai/codex package ships for this platform, run
// directly: its bin/codex.js only re-spawns it, at 50 MB of node a process.
export function codexBinary(): string {
  const override = process.env.AGENT_TEAM_CODEX_BIN;
  if (override) {
    if (!path.isAbsolute(override) || !fs.statSync(override, { throwIfNoEntry: false })?.isFile()) {
      throw new Error("AGENT_TEAM_CODEX_BIN must be an absolute path to the Codex executable");
    }
    return override;
  }
  const target = PLATFORM_PACKAGES[`${process.platform}-${process.arch}`];
  if (!target) throw new Error(`Codex has no binary for ${process.platform}-${process.arch}`);
  const [pkg, triple] = target;
  const root = path.dirname(require.resolve(`${pkg}/package.json`));
  const bin = path.join(
    root,
    "vendor",
    triple,
    "bin",
    process.platform === "win32" ? "codex.exe" : "codex",
  );
  if (!fs.existsSync(bin)) throw new Error(`Codex binary missing: ${bin} (npm install)`);
  return bin;
}
