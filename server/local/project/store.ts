import { statePath } from "../config/storage";
import type { Project } from "../../core/project/project";
import * as fs from "fs";
import * as path from "path";
import { fromMsysPath } from "../platform/paths";

// A project: a lead and its sessions across devices and folders.
// Its external memory lives here, in the server's data
// directory, not in the repository: structured objectives (objectives.ts)
// and free-form notes the lead (or its subagents) keep as markdown files.
//
//   .yoke/projects/<id>/project.json
//   .yoke/projects/<id>/objectives/<area>/<name>.toml
//   .yoke/projects/<id>/issues/<module>.toml
//   .yoke/projects/<id>/notes/*.md

export class ProjectStore {
  private dir: string;
  private projects = new Map<string, Project>();

  constructor(
    protected readonly baseDir: string,
    include?: (project: Project) => boolean,
  ) {
    this.dir = statePath(baseDir, "projects");
    if (!fs.existsSync(this.dir)) return;
    for (const id of fs.readdirSync(this.dir)) {
      const file = path.join(this.dir, id, "project.json");
      if (!fs.existsSync(file)) continue;
      try {
        const p = JSON.parse(fs.readFileSync(file, "utf-8")) as Project;
        if (p?.id !== id || typeof p.root !== "string" || typeof p.name !== "string")
          throw Error("Invalid project metadata");
        if (!p.hostId || p.hostId === "local") p.root = fromMsysPath(p.root);
        if (p.folders !== undefined) {
          if (
            !Array.isArray(p.folders) ||
            p.folders.some(
              (f) =>
                typeof f?.hostId !== "string" || !f.hostId || typeof f.path !== "string" || !f.path,
            )
          )
            throw Error("Invalid project folders");
          for (const f of p.folders) if (f.hostId === "local") f.path = fromMsysPath(f.path);
        }
        if (include && !include(p)) continue;
        this.projects.set(p.id, p);
      } catch (e) {
        console.error(`[projects] ${file} unreadable; the project is skipped`, e);
      }
    }
  }

  list(): Project[] {
    return [...this.projects.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): Project | undefined {
    return this.projects.get(id);
  }

  isDeleted(id: string): boolean {
    if (this.projects.has(id)) return false;
    try {
      fs.lstatSync(path.join(this.dir, id));
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }

  notesDir(id: string): string {
    return path.join(this.dir, id, "notes");
  }

  objectivesDir(id: string): string {
    return path.join(this.dir, id, "objectives");
  }

  issuesDir(id: string): string {
    return path.join(this.dir, id, "issues");
  }

  create(
    name: string,
    root: string,
    task?: Pick<Project, "taskProject" | "hostId" | "leadWorkspaceId">,
  ): Project {
    const id = `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const project: Project = {
      id,
      name,
      root,
      leadWorkspaceId: null,
      createdAt: Date.now(),
      ...task,
    };
    try {
      fs.mkdirSync(this.notesDir(id), { recursive: true });
      fs.mkdirSync(this.objectivesDir(id), { recursive: true });
      this.save(project);
    } catch (e) {
      this.remove(id);
      throw e;
    }
    return project;
  }

  save(project: Project): void {
    this.projects.set(project.id, project);
    this.write(path.join(this.dir, project.id, "project.json"), project);
  }

  // Drops the project with its objectives and notes.
  remove(id: string): void {
    this.projects.delete(id);
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
  }

  private write(file: string, data: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}
