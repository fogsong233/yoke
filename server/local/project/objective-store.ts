import * as fs from "fs";
import * as path from "path";
import { DirWatcher, filesSignature } from "./watch";
import {
  checkId,
  parse,
  serialize,
  type Objective,
  type BrokenObjective,
} from "../../core/project/objectives";
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

// Archived objectives keep their id under this directory; "_" cannot start
// an area name, so it never collides with one.
const ARCHIVE = "_archive";

type Entry = Objective | BrokenObjective;

export class ObjectiveStore {
  private cache = new Map<string, { key: string; value: Entry }>();
  private watcher: DirWatcher | null = null;

  constructor(readonly dir: string) {}

  // Every objective file, active and archived, parsed; unreadable ones as
  // BrokenObjective. Never throws for what is on disk.
  list(): Entry[] {
    const out: Entry[] = [];
    const present = new Set<string>();
    for (const { file, id, archived, badName } of this.files()) {
      let key: string;
      try {
        const st = fs.statSync(file, { bigint: true });
        if (!st.isFile()) continue;
        key = `${st.ino}:${st.size}:${st.mtimeNs}`;
      } catch {
        continue;
      }
      present.add(file);
      if (badName) {
        out.push({ id, error: "bad file name: use lowercase letters, digits and -", archived });
        continue;
      }
      const cached = this.cache.get(file);
      if (cached?.key === key) {
        out.push(cached.value);
        continue;
      }
      const value = this.read(file, id, archived);
      this.cache.set(file, { key, value });
      out.push(value);
    }
    for (const file of this.cache.keys()) if (!present.has(file)) this.cache.delete(file);
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  // How many objective files there are and their bytes, on the board and in
  // the archive.
  sizes(): Record<"board" | "archive", { files: number; bytes: number }> {
    const out = { board: { files: 0, bytes: 0 }, archive: { files: 0, bytes: 0 } };
    for (const { file, archived } of this.files()) {
      try {
        const at = out[archived ? "archive" : "board"];
        at.bytes += fs.statSync(file).size;
        at.files++;
      } catch {
        // Gone since it was listed.
      }
    }
    return out;
  }

  // The objective with this id, active or archived.
  get(id: string): Objective | undefined {
    checkId(id);
    for (const archived of [false, true]) {
      const file = this.fileOf(id, archived);
      if (!fs.existsSync(file)) continue;
      const value = this.read(file, id, archived);
      if ("error" in value) throw new Error(`${id} cannot be read: ${value.error}`);
      return value;
    }
    return undefined;
  }

  // Writes where the objective lives (archived or not); never over a file
  // that cannot be read, and never a file that would not read back.
  write(objective: Objective): void {
    checkId(objective.id);
    const archived = !!objective.archived;
    const file = this.fileOf(objective.id, archived);
    if (fs.existsSync(this.fileOf(objective.id, !archived))) {
      throw new Error(`${objective.id} is ${archived ? "active" : "archived"}; move it instead`);
    }
    if (fs.existsSync(file)) {
      const current = this.read(file, objective.id, archived);
      if ("error" in current) {
        throw new Error(`${objective.id} cannot be read (${current.error}); fix the file first`);
      }
    }
    const text = serialize(objective);
    parse(objective.id, text);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    this.cache.delete(file);
    this.settled();
  }

  remove(id: string): void {
    checkId(id);
    for (const archived of [false, true]) {
      const file = this.fileOf(id, archived);
      fs.rmSync(file, { force: true });
      this.cache.delete(file);
    }
    this.settled();
  }

  // Calls `onChange` (debounced) when files change on disk by other hands;
  // the store's own writes do not echo back.
  watch(onChange: () => void): void {
    fs.mkdirSync(this.dir, { recursive: true });
    this.watcher?.close();
    this.watcher = new DirWatcher(
      () => {
        const archive = path.join(this.dir, ARCHIVE);
        const dirs = [path.dirname(this.dir), this.dir, ...this.areaDirs(this.dir)];
        if (fs.existsSync(archive)) dirs.push(archive, ...this.areaDirs(archive));
        return dirs;
      },
      () => filesSignature(this.files().map((f) => f.file)),
      onChange,
      this.dir,
    );
  }

  close(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  // After the store's own change: what the watcher will see is known.
  private settled(): void {
    this.watcher?.settled();
  }

  private fileOf(id: string, archived: boolean): string {
    return archived
      ? path.join(this.dir, ARCHIVE, `${id}.toml`)
      : path.join(this.dir, `${id}.toml`);
  }

  private areaDirs(root: string): string[] {
    try {
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== ARCHIVE)
        .map((e) => path.join(root, e.name));
    } catch {
      return [];
    }
  }

  private files(): Array<{ file: string; id: string; archived: boolean; badName: boolean }> {
    const out: Array<{ file: string; id: string; archived: boolean; badName: boolean }> = [];
    const scan = (root: string, archived: boolean) => {
      for (const areaDir of this.areaDirs(root)) {
        const area = path.basename(areaDir);
        let names: string[];
        try {
          names = fs.readdirSync(areaDir);
        } catch {
          continue;
        }
        for (const f of names) {
          // Editor lock and backup files start with a dot.
          if (!f.endsWith(".toml") || f.startsWith(".")) continue;
          const name = f.slice(0, -".toml".length);
          const badName = !NAME_PATTERN.test(area) || !NAME_PATTERN.test(name);
          out.push({ file: path.join(areaDir, f), id: `${area}/${name}`, archived, badName });
        }
      }
    };
    if (fs.existsSync(this.dir)) {
      scan(this.dir, false);
      scan(path.join(this.dir, ARCHIVE), true);
    }
    return out;
  }

  private read(file: string, id: string, archived: boolean): Entry {
    try {
      const o = parse(id, fs.readFileSync(file, "utf-8"), fs.statSync(file).mtimeMs);
      return archived ? { ...o, archived } : o;
    } catch (e) {
      const error = e instanceof Error ? e.message.split("\n")[0] : String(e);
      return archived ? { id, error, archived } : { id, error };
    }
  }
}
