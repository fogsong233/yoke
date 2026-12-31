import * as fs from "fs";
import * as path from "path";
import { DirWatcher, filesSignature } from "./watch";
import {
  MODULE_PATTERN,
  checkModuleId,
  parseModule,
  serializeModule,
  type ModuleEntry,
  type IssueModule,
} from "../../core/project/issues";
// The highest number of each day ever in use, so a closed issue's number
// is never given again.
const COUNTERS = ".ids.json";
const DATED = /^(\d\d-\d\d)#(\d+)$/;

export class IssueStore {
  private cache = new Map<string, { key: string; value: ModuleEntry }>();
  private watcher: DirWatcher | null = null;

  constructor(readonly dir: string) {}

  // Every module file, parsed; unreadable ones as BrokenModule. Never throws
  // for what is on disk.
  list(): ModuleEntry[] {
    const out: ModuleEntry[] = [];
    const present = new Set<string>();
    for (const { file, id, dir } of this.files()) {
      if (dir) {
        out.push({ id, error: "a directory: module files go right in issues/" });
        continue;
      }
      let key: string;
      try {
        const st = fs.statSync(file, { bigint: true });
        if (!st.isFile()) continue;
        key = `${st.ino}:${st.size}:${st.mtimeNs}`;
      } catch {
        continue;
      }
      present.add(file);
      if (!MODULE_PATTERN.test(id)) {
        out.push({ id, error: "bad file name: use lowercase letters, digits and -" });
        continue;
      }
      const cached = this.cache.get(file);
      if (cached?.key === key) {
        out.push(cached.value);
        continue;
      }
      const value = this.read(file, id);
      this.cache.set(file, { key, value });
      out.push(value);
    }
    for (const file of this.cache.keys()) if (!present.has(file)) this.cache.delete(file);
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  // How many module files there are and their bytes.
  size(): { files: number; bytes: number } {
    const out = { files: 0, bytes: 0 };
    for (const { file, dir } of this.files()) {
      if (dir) continue;
      try {
        out.bytes += fs.statSync(file).size;
        out.files++;
      } catch {
        // Gone since it was listed.
      }
    }
    return out;
  }

  get(id: string): IssueModule | undefined {
    checkModuleId(id);
    const file = this.fileOf(id);
    if (!fs.existsSync(file)) return undefined;
    const value = this.read(file, id);
    if ("error" in value) throw new Error(`${id} cannot be read: ${value.error}`);
    return value;
  }

  write(m: IssueModule): void {
    this.writeAll([m]);
  }

  // In this order, each checked first: never over a file that cannot be
  // read, and never a file that would not read back.
  writeAll(modules: IssueModule[]): void {
    const texts = modules.map((m) => {
      checkModuleId(m.id);
      const file = this.fileOf(m.id);
      if (fs.existsSync(file) && "error" in this.read(file, m.id)) {
        throw new Error(`${m.id} cannot be read; fix the file first`);
      }
      const text = serializeModule(m);
      parseModule(m.id, text);
      return { file, text };
    });
    try {
      for (const { file, text } of texts) {
        this.put(file, text);
        this.cache.delete(file);
      }
    } finally {
      this.watcher?.settled();
    }
  }

  remove(id: string): void {
    checkModuleId(id);
    const file = this.fileOf(id);
    fs.rmSync(file, { force: true });
    this.cache.delete(file);
    this.watcher?.settled();
  }

  // The next MM-DD#N of `day` (the server's local date), past every number
  // of that day in `taken` or ever reserved. Writes nothing: reserve() what
  // is kept.
  allocate(taken: Iterable<string>, day = new Date()): string {
    const prefix = `${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    let n = Number(this.counters()[prefix]) || 0;
    for (const id of taken) {
      const m = DATED.exec(id);
      if (m?.[1] === prefix) n = Math.max(n, Number(m[2]));
    }
    return `${prefix}#${n + 1}`;
  }

  // Ids that were in use: their numbers are never handed out again, even
  // once their issues are closed.
  reserve(ids: Iterable<string>): void {
    const counters = this.counters();
    let changed = false;
    for (const id of ids) {
      const m = DATED.exec(id);
      if (!m || (Number(counters[m[1]]) || 0) >= Number(m[2])) continue;
      counters[m[1]] = Number(m[2]);
      changed = true;
    }
    if (changed) this.put(path.join(this.dir, COUNTERS), JSON.stringify(counters) + "\n");
  }

  private counters(): Record<string, number> {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(path.join(this.dir, COUNTERS), "utf-8"));
      if (raw && typeof raw === "object") return raw as Record<string, number>;
    } catch {
      // None yet, or unreadable: the ids in use still count.
    }
    return {};
  }

  // The directory need not be there: the project's own is watched too.
  watch(onChange: () => void): void {
    this.watcher?.close();
    this.watcher = new DirWatcher(
      () => [path.dirname(this.dir), this.dir],
      () => filesSignature(this.files().map((f) => f.file)),
      onChange,
      this.dir,
    );
  }

  close(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  private put(file: string, text: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  }

  private fileOf(id: string): string {
    return path.join(this.dir, `${id}.toml`);
  }

  // Module files, and the directories beside them (a copy one level too
  // deep) to point out.
  private files(): Array<{ file: string; id: string; dir?: boolean }> {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.dir, { withFileTypes: true });
    } catch {
      return [];
    }
    // Editor lock and backup files start with a dot.
    return entries
      .filter((e) => !e.name.startsWith("."))
      .flatMap((e) =>
        e.isDirectory()
          ? [{ file: path.join(this.dir, e.name), id: e.name, dir: true }]
          : e.name.endsWith(".toml")
            ? [{ file: path.join(this.dir, e.name), id: e.name.slice(0, -".toml".length) }]
            : [],
      );
  }

  private read(file: string, id: string): ModuleEntry {
    try {
      return parseModule(id, fs.readFileSync(file, "utf-8"), fs.statSync(file).mtimeMs);
    } catch (e) {
      return { id, error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
    }
  }
}
