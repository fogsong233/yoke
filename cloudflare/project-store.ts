import type { Store } from "./store";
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

const dated = /^(\d\d-\d\d)#(\d+)$/;
const chunkBytes = 512 * 1024;
type Kind = "project" | "objectives" | "issues" | "notes" | "counters";
type Entry = { name: string; bytes: number };
type Owner = Pick<Store, "state"> & { checkCapacity?(): void };

function checkKey(name: string) {
  if (Buffer.byteLength(name) > 4096 || name.includes("\0"))
    throw Error("Invalid project record key");
}

export class ProjectData implements ProjectStorage {
  private projects = new Map<string, Project>();
  private readonly sql;
  constructor(private readonly store: Owner) {
    this.sql = store.state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS projects_data (
      project TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
      part INTEGER NOT NULL, bytes INTEGER NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY(project,kind,name,part)
    )`);
    const ids = this.sql
      .exec<{ project: string }>(
        "SELECT project FROM projects_data WHERE kind='project' AND part=0",
      )
      .toArray();
    for (const { project: id } of ids) {
      const p = JSON.parse(this.read(id, "project", "")!) as Project;
      if (p.id !== id) throw Error("Project identity mismatch");
      this.projects.set(id, p);
    }
  }

  private commit(fn: () => void) {
    try {
      this.store.state.storage.transactionSync(fn);
      this.store.checkCapacity?.();
    } catch {
      this.store.state.abort("Failed to persist project data");
    }
  }
  private require(id: string) {
    if (!this.projects.has(id)) throw Error("Unknown project");
  }
  private entries(id: string, kind: Kind) {
    this.require(id);
    return this.sql
      .exec<Entry>(
        "SELECT name,bytes FROM projects_data WHERE project=? AND kind=? AND part=0 ORDER BY name",
        id,
        kind,
      )
      .toArray();
  }
  private size(id: string, kind: Kind) {
    this.require(id);
    return this.sql
      .exec<{ files: number; bytes: number }>(
        "SELECT count(*) AS files,coalesce(sum(bytes),0) AS bytes FROM projects_data WHERE project=? AND kind=? AND part=0",
        id,
        kind,
      )
      .toArray()[0];
  }
  private read(id: string, kind: Kind, name: string) {
    if (kind !== "project") this.require(id);
    checkKey(name);
    const parts: Buffer[] = [];
    let bytes = 0;
    for (const row of this.sql.exec<{ part: number; bytes: number; data: ArrayBuffer }>(
      "SELECT part,bytes,data FROM projects_data WHERE project=? AND kind=? AND name=? ORDER BY part",
      id,
      kind,
      name,
    )) {
      if (row.part !== parts.length || (row.part && row.bytes !== bytes))
        throw Error("Invalid project record");
      bytes = row.bytes;
      parts.push(Buffer.from(row.data));
    }
    if (!parts.length) return undefined;
    const data = Buffer.concat(parts);
    if (data.length !== bytes) throw Error("Truncated project record");
    return data.toString();
  }
  private change(id: string, kind: Kind, items: [string, string | undefined][]) {
    if (kind !== "project") this.require(id);
    if (!items.length) return;
    checkKey(id);
    for (const [name] of items) checkKey(name);
    this.commit(() => {
      for (const [name, value] of items) this.replace(id, kind, name, value);
    });
  }
  private replace(id: string, kind: Kind, name: string, value: string | undefined) {
    this.sql.exec(
      "DELETE FROM projects_data WHERE project=? AND kind=? AND name=?",
      id,
      kind,
      name,
    );
    if (value === undefined) return;
    const data = Buffer.from(value);
    for (let part = 0; part === 0 || part * chunkBytes < data.length; part++)
      this.sql.exec(
        "INSERT INTO projects_data(project,kind,name,part,bytes,data) VALUES(?,?,?,?,?,?)",
        id,
        kind,
        name,
        part,
        data.length,
        data.subarray(part * chunkBytes, (part + 1) * chunkBytes),
      );
  }
  restore(leads: Project[]) {
    const seen = new Set<string>();
    const missing: Project[] = [];
    for (const lead of leads) {
      checkKey(lead.id);
      if (seen.has(lead.id)) throw Error("Multiple lead workspaces for the same project");
      seen.add(lead.id);
      const saved = this.projects.get(lead.id);
      if (!saved) missing.push(lead);
      else if (
        saved.leadWorkspaceId !== lead.leadWorkspaceId ||
        saved.hostId !== lead.hostId ||
        saved.root !== lead.root
      )
        throw Error("Project does not match its lead workspace");
    }
    for (const id of this.projects.keys())
      if (!seen.has(id)) throw Error("Project is missing its lead workspace");
    if (!missing.length) return;
    this.commit(() => {
      for (const p of missing) this.replace(p.id, "project", "", JSON.stringify(p));
    });
    for (const p of missing) this.projects.set(p.id, p);
  }
  list() {
    return [...this.projects.values()].sort((a, b) => a.createdAt - b.createdAt);
  }
  get(id: string) {
    return this.projects.get(id);
  }
  create(
    name: string,
    root: string,
    task?: Pick<Project, "taskProject" | "hostId" | "leadWorkspaceId">,
  ) {
    const p: Project = {
      id: "proj-" + randomUUID(),
      name,
      root,
      leadWorkspaceId: null,
      createdAt: Date.now(),
      ...task,
    };
    this.projects.set(p.id, p);
    return p;
  }
  save(p: Project) {
    this.change(p.id, "project", [["", JSON.stringify(p)]]);
    this.projects.set(p.id, p);
  }
  remove(id: string) {
    this.commit(() => this.sql.exec("DELETE FROM projects_data WHERE project=?", id));
    this.projects.delete(id);
  }
  notesDir(id: string) {
    return "projects/" + id + "/notes";
  }
  board(id: string): ReturnType<ProjectStorage["board"]> {
    const get = (key: string) => {
      checkId(key);
      const value = this.read(id, "objectives", key);
      return value === undefined ? undefined : (JSON.parse(value) as Objective);
    };
    return {
      get,
      list: () => this.entries(id, "objectives").map((row) => get(row.name)!),
      write: (o) => {
        checkId(o.id);
        if (o.archived || get(o.id)?.archived) throw Error("Archived objective");
        parse(o.id, serialize(o));
        this.change(id, "objectives", [[o.id, JSON.stringify(o)]]);
      },
      remove: (key) => this.change(id, "objectives", [[key, undefined]]),
      sizes: () => ({ board: this.size(id, "objectives"), archive: { files: 0, bytes: 0 } }),
      watch: () => {},
      close: () => {},
    };
  }
  issues(id: string): ReturnType<ProjectStorage["issues"]> & { atomicWriteAll: true } {
    const get = (key: string) => {
      checkModuleId(key);
      const value = this.read(id, "issues", key);
      return value === undefined ? undefined : (JSON.parse(value) as IssueModule);
    };
    const writeAll = (modules: IssueModule[]) => {
      this.change(
        id,
        "issues",
        modules.map((m) => {
          checkModuleId(m.id);
          parseModule(m.id, serializeModule(m));
          return [m.id, JSON.stringify(m)];
        }),
      );
    };
    const counter = (day: string) => Number(this.read(id, "counters", day) ?? 0);
    return {
      get,
      list: () => this.entries(id, "issues").map((row) => get(row.name)!),
      write: (m) => writeAll([m]),
      atomicWriteAll: true,
      writeAll,
      remove: (key) => this.change(id, "issues", [[key, undefined]]),
      size: () => this.size(id, "issues"),
      reserve: (ids) => {
        const maxima = new Map<string, number>();
        for (const key of ids) {
          const match = dated.exec(key);
          if (match) maxima.set(match[1], Math.max(maxima.get(match[1]) ?? 0, Number(match[2])));
        }
        this.change(
          id,
          "counters",
          [...maxima].filter(([day, n]) => n > counter(day)).map(([day, n]) => [day, String(n)]),
        );
      },
      allocate: (taken, day = new Date()) => {
        const prefix = day.toISOString().slice(5, 10);
        let n = counter(prefix);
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
    return this.size(id, "notes");
  }
  notes(id: string, canWrite: boolean) {
    const files = () => this.entries(id, "notes").map((e) => e.name);
    return notesTool(canWrite, {
      list: files,
      read: (file) => {
        const value = this.read(id, "notes", file);
        if (value === undefined) throw Error("Unknown note");
        return value;
      },
      write: (file, content) => {
        for (const name of files())
          if (file.startsWith(name + "/") || name.startsWith(file + "/"))
            throw Error("Note conflicts with a directory");
        this.change(id, "notes", [[file, content]]);
      },
    });
  }
  note(id: string, path: string) {
    if (!this.get(id) || !(path === "notes" || path.startsWith("notes/"))) return null;
    const key = path.slice(6).replace(/\/$/, "");
    if (key && key.split("/").some((p) => !p || /^[.]+$|[\\:\0]/.test(p))) return null;
    const content = this.read(id, "notes", key);
    if (content !== undefined) return { kind: "text" as const, path, content, truncated: false };
    const prefix = key ? key + "/" : "";
    const dirs = new Map<string, { dir: boolean; name: string; size: number }>();
    for (const { name: file, bytes } of this.entries(id, "notes")) {
      if (!file.startsWith(prefix)) continue;
      const [name, more] = file.slice(prefix.length).split("/");
      dirs.set(name, { name, dir: !!more, size: more ? 0 : bytes });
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
