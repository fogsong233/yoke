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
