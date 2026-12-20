import { fromMsysPath } from "../platform/paths";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

// Shell-style directory completion for the new-workspace path field.
// "/home/yk"  → directories in /home starting with "yk"
// "/home/"    → directories in /home
// "~/wo"      → ~ expands to the home directory
// Hidden directories only appear when the partial itself starts with ".".
export function completeDirs(prefix: string, limit = 50): string[] {
  let p = fromMsysPath(prefix.trim()).replaceAll(path.sep, "/");
  if (!p) p = os.homedir() + path.sep;
  if (p === "~" || p.startsWith("~/")) {
    p = path.join(os.homedir(), p.slice(1) || "/");
  }
  if (!path.isAbsolute(p)) return [];

  const endsWithSep = p.endsWith("/") || p.endsWith(path.sep);
  const dir = endsWithSep ? p : path.dirname(p);
  const partial = endsWithSep ? "" : path.basename(p);

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const isDir = (e: fs.Dirent): boolean => {
    if (e.isDirectory()) return true;
    if (!e.isSymbolicLink()) return false;
    try {
      return fs.statSync(path.join(dir, e.name)).isDirectory();
    } catch {
      return false;
    }
  };

  return entries
    .filter((e) => e.name.startsWith(partial))
    .filter((e) => partial.startsWith(".") || !e.name.startsWith("."))
    .filter(isDir)
    .map((e) => e.name)
    .sort()
    .slice(0, limit)
    .map((n) => path.join(dir, n) + path.sep);
}

// Only project creation may add a missing leaf. Completion, opening a folder
// and resolving a worker's relative cwd must never create directories.
export function resolveWorkspacePath(
  input: string,
  { root, createIfMissing }: { root?: string; createIfMissing?: boolean } = {},
): string | null {
  if (typeof input !== "string" || /\p{Cc}/u.test(input)) return null;
  let p = fromMsysPath(input.trim()).replaceAll(path.sep, "/");
  if (!p) return null;
  if (p === "~" || p.startsWith("~/")) p = path.join(os.homedir(), p.slice(1));
  if (!path.isAbsolute(p) && root && path.isAbsolute(root)) p = path.resolve(root, p);
  if (!path.isAbsolute(p)) return null;
  p = path.resolve(p);
  try {
    if (createIfMissing !== true) return fs.statSync(p).isDirectory() ? p : null;
    if (root && (!path.isAbsolute(root) || /\p{Cc}/u.test(root))) return null;
    if (root) {
      const rel = path.relative(root, p);
      if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return null;
    }
    const current = fs.lstatSync(p, { throwIfNoEntry: false });
    if (current)
      return current.isDirectory() && path.relative(p, fs.realpathSync.native(p)) === "" ? p : null;
    const parts = input.trim().replaceAll(path.sep, "/").replace(/\/+$/, "").split("/");
    if (parts.includes("..") || parts.at(-1) === ".") return null;
    const parent = path.dirname(p);
    // A link/junction in any component must not redirect a write elsewhere.
    if (path.relative(parent, fs.realpathSync.native(parent)) !== "") return null;
    fs.mkdirSync(p, { mode: 0o700 });
    return fs.lstatSync(p).isDirectory() && path.relative(p, fs.realpathSync.native(p)) === ""
      ? p
      : null;
  } catch {
    return null;
  }
}
