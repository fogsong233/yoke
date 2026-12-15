import * as fs from "fs";
import * as path from "path";
const SKIP_WINDOWS_USERS = new Set(["public", "default", "default user", "all users"]);

export function isWsl(procVersionPath = "/proc/version"): boolean {
  try {
    return /microsoft|wsl/i.test(fs.readFileSync(procVersionPath, "utf-8"));
  } catch {
    return false;
  }
}

export function detectWslChromeUserDataDir(usersRoot = "/mnt/c/Users"): string | undefined {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(usersRoot, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const candidates: Array<{ dir: string; hasPort: boolean; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (SKIP_WINDOWS_USERS.has(entry.name.toLowerCase())) continue;
    const dir = path.join(
      usersRoot,
      entry.name,
      "AppData",
      "Local",
      "Google",
      "Chrome",
      "User Data",
    );
    const portFile = path.join(dir, "DevToolsActivePort");
    const localState = path.join(dir, "Local State");
    try {
      const portStat = fs.statSync(portFile);
      candidates.push({ dir, hasPort: true, mtimeMs: portStat.mtimeMs });
      continue;
    } catch {
      // Fall through to Local State check.
    }
    try {
      const stateStat = fs.statSync(localState);
      candidates.push({ dir, hasPort: false, mtimeMs: stateStat.mtimeMs });
    } catch {
      // Not a Chrome profile directory.
    }
  }
  candidates.sort((a, b) => Number(b.hasPort) - Number(a.hasPort) || b.mtimeMs - a.mtimeMs);
  return candidates[0]?.dir;
}
