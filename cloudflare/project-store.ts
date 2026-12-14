import { randomUUID } from "node:crypto";
import type { ProjectStorage } from "../service/src/project/manager";
import type { Project } from "../service/src/project/store";
import { notesTool } from "../service/src/project/notes";
import { checkId, parse, serialize, type Objective } from "../service/src/project/objectives";
import {
  checkModuleId,
  parseModule,
  serializeModule,
  type IssueModule,
} from "../service/src/project/issues";

const size = (values: string[]) => ({
  files: values.length,
  bytes: values.reduce((n, v) => n + Buffer.byteLength(v), 0),
});
const dated = /^(\d\d-\d\d)#(\d+)$/;

export class ProjectData implements ProjectStorage {
  private projects = new Map<string, Project>();
  private rows = new Map<string, Map<string, string>>();
  constructor(private readonly allowEphemeral = false) {}
  private writable() {
    if (!this.allowEphemeral)
      throw Error("Board and note writes require persistent project storage.");
  }
  private group(id: string, kind: string) {
    if (!this.projects.has(id)) throw Error("Unknown project");
    const key = id + "/" + kind;
    let group = this.rows.get(key);
    if (!group) {
      group = new Map();
      this.rows.set(key, group);
    }
    return group;
  }
  list() {
    return [...this.projects.values()].sort((a, b) => a.createdAt - b.createdAt);
  }
  get(id: string) {
    return this.projects.get(id);
  }
  create(name: string, root: string) {
    const p = {
      id: "proj-" + randomUUID(),
      name,
      root,
      leadWorkspaceId: null,
      createdAt: Date.now(),
    };
    this.projects.set(p.id, p);
    return p;
  }
  save(p: Project) {
    this.projects.set(p.id, p);
  }
  remove(id: string) {
    this.projects.delete(id);
    for (const key of this.rows.keys()) if (key.startsWith(id + "/")) this.rows.delete(key);
  }
  notesDir(id: string) {
    return "projects/" + id + "/notes";
  }
  board(id: string): ReturnType<ProjectStorage["board"]> {
    const rows = () => this.group(id, "objectives");
    const get = (key: string) => {
      checkId(key);
      const value = rows().get(key);
      return value ? (JSON.parse(value) as Objective) : undefined;
    };
    return {
      get,
      list: () => [...rows().keys()].sort().map((key) => get(key)!),
      write: (o) => {
        this.writable();
        checkId(o.id);
        if (o.archived || get(o.id)?.archived) throw Error("Archived objective");
        parse(o.id, serialize(o));
        rows().set(o.id, JSON.stringify(o));
      },
      remove: (key) => rows().delete(key),
      sizes: () => ({ board: size([...rows().values()]), archive: size([]) }),
      watch: () => {},
      close: () => {},
    };
  }
  issues(id: string): ReturnType<ProjectStorage["issues"]> {
    const rows = () => this.group(id, "issues");
    const counters = () => this.group(id, "counters");
    const get = (key: string) => {
      checkModuleId(key);
      const value = rows().get(key);
      return value ? (JSON.parse(value) as IssueModule) : undefined;
    };
    const writeAll = (modules: IssueModule[]) => {
      this.writable();
      for (const m of modules) {
        checkModuleId(m.id);
        parseModule(m.id, serializeModule(m));
      }
      for (const m of modules) rows().set(m.id, JSON.stringify(m));
    };
    return {
      get,
      list: () => [...rows().keys()].sort().map((key) => get(key)!),
      write: (m) => writeAll([m]),
      writeAll,
      remove: (key) => rows().delete(key),
      size: () => size([...rows().values()]),
      reserve: (ids) => {
        for (const key of ids) {
          const match = dated.exec(key);
          if (match && Number(match[2]) > Number(counters().get(match[1]) ?? 0))
            counters().set(match[1], match[2]);
        }
      },
      allocate: (taken, day = new Date()) => {
        const prefix = day.toISOString().slice(5, 10);
        let n = Number(counters().get(prefix) ?? 0);
        for (const key of taken) {
          const match = dated.exec(key);
          if (match?.[1] === prefix) n = Math.max(n, Number(match[2]));
        }
        return prefix + "#" + (n + 1);
      },
      watch: () => {},
      close: () => {},
    };
  }
  notesSize(id: string) {
    return size([...this.group(id, "notes").values()]);
  }
  notes(id: string, canWrite: boolean) {
    const rows = () => this.group(id, "notes");
    return notesTool(this.notesDir(id), canWrite, {
      list: () => [...rows().keys()].sort(),
      read: (file) => {
        const value = rows().get(file);
        if (value === undefined) throw Error("Unknown note");
        return value;
      },
      write: (file, content) => {
        this.writable();
        for (const name of rows().keys())
          if (file.startsWith(name + "/") || name.startsWith(file + "/"))
            throw Error("Note conflicts with a directory");
        rows().set(file, content);
      },
    });
  }
  note(id: string, path: string) {
    if (!this.get(id) || !(path === "notes" || path.startsWith("notes/"))) return null;
    const key = path.slice(6).replace(/\/$/, "");
    if (key && key.split("/").some((p) => !p || /^[.]+$|[\\:\0]/.test(p))) return null;
    const rows = this.group(id, "notes");
    const content = rows.get(key);
    if (content !== undefined) return { kind: "text" as const, path, content, truncated: false };
    const prefix = key ? key + "/" : "";
    const dirs = new Map<string, { dir: boolean; name: string; size: number }>();
    for (const [file, value] of rows) {
      if (!file.startsWith(prefix)) continue;
      const [name, more] = file.slice(prefix.length).split("/");
      dirs.set(name, { name, dir: !!more, size: more ? 0 : Buffer.byteLength(value) });
    }
    if (key && !dirs.size) return null;
    return {
      kind: "dir" as const,
      path,
      entries: [...dirs.values()].sort(
        (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name),
      ),
      truncated: false,
    };
  }
}
