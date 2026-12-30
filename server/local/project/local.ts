import { storageLayout } from "../config/storage";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { writePrivateFile } from "../platform/private-files";
import { resolveWorkspacePath } from "../repo/dirs";
import { fromMsysPath } from "../platform/paths";
import { gitCommitsSince, gitHead, gitStatus, gitWorktrees, repositoryRoot } from "../repo/git";
import { ProjectManager, type ProjectHost, type ProjectStorage } from "../../core/project/manager";
import { ProjectStore } from "./store";
import { type Project } from "../../core/project/project";
import { IssueStore } from "./issue-store";
import { ObjectiveStore } from "./objective-store";
import { directory, read } from "./local-files";
import { notesTool } from "../../core/project/notes";
class LocalProjectStore extends ProjectStore implements ProjectStorage {
  board(id: string) {
    return new ObjectiveStore(this.objectivesDir(id));
  }
  issues(id: string) {
    return new IssueStore(this.issuesDir(id));
  }
  notesSize(id: string) {
    return folderSize(this.notesDir(id));
  }
  notes(id: string, canWrite: boolean) {
    const base = this.baseDir;
    const components = [storageLayout(base).name, "projects", id, "notes"];
    function resolve(file: string, create = false) {
      const parts = file.split("/");
      const name = parts.pop()!;
      const abs = path.join(directory(base, [...components, ...parts], create), name);
      const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("Linked notes are unavailable");
      return abs;
    }
    return notesTool(canWrite, {
      async list() {
        return (await fs.promises.readdir(directory(base, components), { recursive: true }))
          .filter((f) => f.endsWith(".md"))
          .map((f) => f.replaceAll(path.sep, "/"));
      },
      read(file) {
        return read(resolve(file), 2 * 1024 * 1024).toString("utf8");
      },
      write(file, content) {
        const abs = resolve(file, true);
        writePrivateFile(abs, content);
      },
    });
  }
}
export function localProjects(
  baseDir: string,
  host: ProjectHost,
  include?: (project: Project) => boolean,
) {
  return new ProjectManager(new LocalProjectStore(baseDir, include), host, {
    gitHead,
    gitStatus,
    gitWorktrees,
    gitCommitsSince,
    repositoryRoot,
    resolve(cwd, root) {
      const input =
        cwd === "~" || cwd.startsWith("~/") ? path.join(os.homedir(), cwd.slice(1)) : cwd;
      return resolveWorkspacePath(
        root === undefined ? input : path.resolve(root, fromMsysPath(input)),
      );
    },
  });
}
// Files under a folder and their bytes; dot files (an editor's) left out.
async function folderSize(dir: string): Promise<{ files: number; bytes: number }> {
  const out = { files: 0, bytes: 0 };
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const at = path.join(dir, e.name);
    if (e.isDirectory()) {
      const sub = await folderSize(at);
      out.files += sub.files;
      out.bytes += sub.bytes;
    } else if (e.isFile()) {
      try {
        out.bytes += (await fs.promises.stat(at)).size;
        out.files++;
      } catch {
        // Gone since it was listed.
      }
    }
  }
  return out;
}
